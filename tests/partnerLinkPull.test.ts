// One pull of a partner's intelligence after another, through the import itself: a record is known by its number, what is here costs
// nothing, and what the partner lists and never sent is asked for once more.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

const h = vi.hoisted(() => ({ store: null as unknown as RowStore, asked: [] as string[], answer: {} as Record<string, unknown> }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeRowStore } = await import('./fixtures/upliftRowStore');
    h.store = makeRowStore();
    return {
        supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/intelStandingStore.js', async (original) => ({ ...await original<typeof import('../lib/db/intelStandingStore')>(), recomputeSubject: async () => undefined, markSubjectsStale: async () => undefined }));
vi.mock('../lib/db/intelCommon.js', async (original) => ({ ...await original<typeof import('../lib/db/intelCommon')>(), dropAiReadsAfterWrite: async () => undefined }));
vi.mock('../lib/db/intelSources.js', async (original) => ({ ...await original<typeof import('../lib/db/intelSources')>(), feedHoldsBlock: async () => false }));
vi.mock('../lib/link/store.js', async (original) => ({
    ...await original<typeof import('../lib/link/store')>(),
    callPartner: async (_id: string, path: string) => { h.asked.push(path); return { ok: true, status: 200, body: JSON.stringify(h.answer) }; },
}));

import { makeRowStore } from './fixtures/upliftRowStore';
import { LEFT_OUT_WORDS, NOT_DONE_WORDS, pullIntel } from '../lib/link/intelIn';
import { forgetHeld } from '../lib/link/held';
import { addPartner, updatePartner } from '../lib/link/partners';
import { PAIRED_WORDS, pairWith } from '../lib/link/index';
import { forgetPace } from '../lib/link/state';
import { THE_ORG_ID } from '../lib/installation';

const id = (n: number, head = 'a'): string => `${head}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P = id(1, 'b'), OTHER = id(2, 'b'), GONE = id(3, 'b');
const at = '2949-01-01T00:00:00.000Z';
const PAGE = '2026-01-01T00:00:00.000Z';
const org = { organization_id: THE_ORG_ID };
const peer = (more: Row = {}): Row => ({ ...org, id: P, label: 'Them', peer_org_name: null, base_url: 'https://their.example', status: 'Active', channels: { reports: true, warrants: true, bulletins: true }, inbound_max_clearance: 1, outbound_max_clearance: 0, intel_synced_at: null, intel_markers_missing: [], last_contact_at: null, created_at: at, sync_alert: null, sync_failures: 0, sync_health: 'healthy', ...more });
const advisory = (n: number, more: Row = {}): Row => ({ id: id(n), target_rsi_handle: 'Wanted', reason: 'the same words', action: 'Caution', uec_reward: 0, status: 'Active', created_at: at, ...more });
const report = (n: number, more: Row = {}): Row => ({ id: id(n), target_id: `T${n}`, subject_type: 'Person', threat_level: 'Low', tags: [], summary: `r${n}`, classification_level: 0, created_at: at, limiting_markers: [], ...more });
const rows = (t: string): Row[] => h.store.tables[t];
const says = (more: Record<string, unknown>): void => { h.answer = { reports: [], warrants: [], bulletins: [], _meta: { fetchedAt: '2949-01-02T00:00:00.000Z' }, ...more }; };
const whole = (): number => h.asked.filter((p) => !p.includes('since=')).length;

beforeEach(() => {
    forgetPace(); forgetHeld(); h.asked = [];
    h.store = makeRowStore({
        settings: [], alliance_records_deleted: [], alliance_peers: [peer()], trusted_intel_feeds: [P, OTHER].map((f) => ({ ...org, id: f, url: 'x', api_key: '' })), security_limiting_markers: [{ ...org, id: 1, code: 'OURS' }],
        intel_reports: [], warrants: [], intel_bulletins: [], intel_report_limiting_markers: [], intel_bulletin_limiting_markers: [], users: [], roles: [], intel_subjects: [],
    });
});

describe('a record is known by its number', () => {
    it('one with the words of a closed copy, or of another partner\'s, comes in beside it', async () => {
        rows('warrants').push({ ...advisory(7), ...org, id: id(7, 'c'), external_id: id(7), source_feed_id: P, status: 'Cancelled', closed_at: at }, { ...advisory(7), ...org, id: id(8, 'c'), external_id: id(8), source_feed_id: OTHER });
        says({ warrants: [advisory(1), advisory(2)] });
        expect(await pullIntel(P)).toBe('in');
        expect(rows('warrants').filter((r) => r.source_feed_id === P).map((r) => r.external_id)).toEqual([id(7), id(1), id(2)]);
    });
    it('one with the words of a record of our own does not', async () => {
        rows('warrants').push({ ...advisory(7), ...org, external_id: null, source_feed_id: null });
        says({ warrants: [advisory(1)] });
        await pullIntel(P);
        expect(rows('warrants')).toHaveLength(1);
    });
});

describe('what is here already', () => {
    it('is passed over before the import, and one still sealed is not here', async () => {
        const held = (n: number, more: Row = {}): Row => ({ ...report(n), ...org, id: id(n, 'c'), external_id: id(n), source_feed_id: P, origin: 'ext', created_by_id: null, review_state: 'accepted', ...more });
        rows('intel_reports').push(...Array.from({ length: 300 }, (_, i) => held(i)), held(900, { classification_level: 2147483647 }));
        says({ reports: [...Array.from({ length: 300 }, (_, i) => report(i)), report(900)] });
        const before = h.store.calls.length;
        expect(await pullIntel(P)).toBe('in');
        expect(h.store.calls.length - before).toBeLessThan(40);
        expect(rows('intel_reports').find((r) => r.external_id === id(900))?.classification_level).toBe(0);
    });
    it('what the database noted as deleted here is not taken in again, nor asked for', async () => {
        rows('alliance_records_deleted').push(...['reports', 'warrants'].map((kind) => ({ ...org, partner_id: P, record: `${kind}:${id(1)}` })), { ...org, partner_id: OTHER, record: `reports:${id(2)}` });
        says({ reports: [report(1), report(2)], warrants: [advisory(1)], current: { reports: [id(1), id(2)], warrants: [id(1)] } });
        await pullIntel(P); await pullIntel(P);
        expect([rows('intel_reports').map((r) => r.external_id), rows('warrants')]).toEqual([[id(2)], []]);
        expect(whole()).toBe(1);
    });
});

describe('an answer that was cut', () => {
    it('is followed by its next pages at once, but not without end', async () => {
        says({ reports: [report(1)], _meta: { fetchedAt: PAGE, more: true } });
        await pullIntel(P);
        expect(h.asked).toHaveLength(4);
        expect(h.asked.slice(1).every((p) => p.includes(encodeURIComponent(PAGE)))).toBe(true);
    });
    it('by a 15.8 server is told by its clock, however many of its records lie close together', async () => {
        const all = Array.from({ length: 1200 }, (_, i) => report(i, { created_at: new Date(Date.UTC(2026, 0, 1) + i * 200).toISOString().replace('Z', '+00:00') }));
        // As 15.8 answers: 500 at the most, and then the moment before the last one, as its database writes it
        Object.defineProperty(h, 'answer', { configurable: true, get: () => {
            const since = Date.parse(decodeURIComponent(/since=([^&]+)/.exec(h.asked[h.asked.length - 1])?.[1] ?? '2000-01-01'));
            const page = all.filter((r) => Date.parse(String(r.created_at)) > since).slice(0, 500);
            return { reports: page, warrants: [], bulletins: [], _meta: { fetchedAt: page.length === 500 ? page[498].created_at : '2026-02-01T00:00:00.000Z' } };
        } });
        try {
            for (let i = 0; i < 3; i += 1) await pullIntel(P);
            expect(rows('intel_reports')).toHaveLength(1200);
            expect(h.asked.length).toBeLessThan(8);
        } finally { Object.defineProperty(h, 'answer', { configurable: true, writable: true, value: {} }); }
    }, 60_000);
});

describe('a record its owner protects better since', () => {
    const DAY = 86_400_000, soon = new Date(Date.now() + DAY).toISOString(), later = new Date(Date.now() + 3 * DAY).toISOString();
    const both = { reports: [report(1), report(2)], bulletins: [{ id: id(3), title: 'T', body: 'b', threat_level: 'Low', classification_level: 0, expires_at: soon, created_at: at, limiting_markers: [] }] };
    const ids = { reports: [id(1), id(2)], warrants: [], bulletins: [id(3)] };
    const now = (marks: Record<string, unknown>): void => says({ current: { ...ids, marks } });
    const levels = (): unknown[] => rows('intel_reports').map((r) => r.classification_level);
    beforeEach(async () => { says({ ...both, current: ids }); await pullIntel(P); for (const r of rows('intel_reports')) r.review_state = 'unverified'; });
    it('is raised here too, and never lowered', async () => {
        now({ reports: [[id(1), 1, [], null]] });
        await pullIntel(P);
        expect(levels()).toEqual([1, 0]);
        rows('intel_reports')[1].classification_level = 4;
        now({ reports: [[id(1), 0, [], null], [id(2), 2, [], null]] });
        await pullIntel(P);
        expect(levels()).toEqual([1, 4]);
    });
    it('gets the marker we have, and is closed while we do not have it', async () => {
        now({ reports: [[id(1), 0, ['OURS'], null], [id(2), 0, ['THEIRS'], null]] });
        await pullIntel(P); await pullIntel(P);
        expect(rows('intel_report_limiting_markers')).toMatchObject([{ report_id: rows('intel_reports')[0].id, marker_id: 1 }]);
        expect(rows('intel_reports').map((r) => r.review_state)).toEqual(['unverified', 'withdrawn']);
        rows('security_limiting_markers').push({ ...org, id: 2, code: 'THEIRS' });
        await pullIntel(P);
        expect(rows('intel_reports')[1].review_state).toBe('unverified');
        expect(rows('intel_report_limiting_markers')).toHaveLength(2);
    });
    it('a bulletin takes its new end, unless one of us ended it', async () => {
        now({ bulletins: [[id(3), 0, [], later]] });
        await pullIntel(P);
        expect(rows('intel_bulletins')[0].expires_at).toBe(later);
        const ended = new Date().toISOString();
        Object.assign(rows('intel_bulletins')[0], { expires_at: ended, filed_at: ended });
        await pullIntel(P);
        expect(rows('intel_bulletins')[0]).toMatchObject({ expires_at: ended, filed_at: ended });
    });
    it('a bulletin one of us renewed keeps the end it was given', async () => {
        Object.assign(rows('intel_bulletins')[0], { last_renewed_by: 5 });
        const ours = rows('intel_bulletins')[0].expires_at;
        now({ bulletins: [[id(3), 0, [], later]] });
        await pullIntel(P);
        expect(rows('intel_bulletins')[0].expires_at).toBe(ours);
    });
    it('is raised here however many markers its neighbours carry', async () => {
        rows('intel_reports').push(...Array.from({ length: 60 }, (_, i) => ({ ...rows('intel_reports')[0], id: id(100 + i, 'c'), external_id: id(100 + i) })));
        rows('security_limiting_markers').push(...Array.from({ length: 24 }, (_, i) => ({ ...org, id: 10 + i, code: `C${i}` })));
        const codes = Array.from({ length: 24 }, (_, i) => `C${i}`), listed = Array.from({ length: 60 }, (_, i) => id(100 + i));
        const marks = (level: number): void => says({ current: { ...ids, reports: [...ids.reports, ...listed], marks: { reports: listed.map((r) => [r, level, codes, null]) } } });
        marks(0); await pullIntel(P);
        expect(rows('intel_report_limiting_markers')).toHaveLength(60 * 24);
        marks(1); await pullIntel(P);
        expect(levels().filter((l) => l === 1)).toHaveLength(60);
    });
    it('with markers that cannot be read is closed as well', async () => {
        now({ reports: [[id(1), 0, Array.from({ length: 1000 }, (_, i) => `C${i}`), null], [id(2), 0, [7], null]] });
        await pullIntel(P);
        expect(rows('intel_reports').map((r) => r.review_state)).toEqual(['withdrawn', 'withdrawn']);
    });
    it('nothing is made of a list that is not one', async () => {
        now({ reports: [[id(1), 'high', []], [7, 3, []], id(1), [id(1), 9_999_999, []]], bulletins: 'all' });
        await pullIntel(P);
        expect(levels()).toEqual([5, 0]);
    });
});

describe('a record that could not be stored', () => {
    const failing = (times: number): void => { let n = 0; h.store.fail = (c) => (c.table === 'intel_reports' && c.verb === 'insert' && (n += 1) <= times ? { code: '57014', message: 'timeout' } : null); };
    const alert = (): unknown => rows('alliance_peers')[0].sync_alert;
    for (const [who, list] of [['15.8', {}], ['this edition', { current: { reports: [id(1), id(2)] } }]] as const) {
        it(`of a partner on ${who} is offered once more, and comes in`, async () => {
            failing(1);
            says({ reports: [report(1), report(2)], ...list });
            expect(await pullIntel(P)).toBe('part');
            expect([alert(), rows('alliance_peers')[0].intel_synced_at]).toEqual([NOT_DONE_WORDS, null]);
            expect(await pullIntel(P)).toBe('in');
            expect(rows('intel_reports').map((r) => r.external_id).sort()).toEqual([id(1), id(2)]);
        });
        it(`of a partner on ${who} is given up when it fails again, and that is said`, async () => {
            failing(99);
            says({ reports: [report(1), report(2)], ...list });
            await pullIntel(P);
            expect(await pullIntel(P)).toBe('part');
            expect(alert()).toBe(LEFT_OUT_WORDS(2));
            expect(rows('alliance_peers')[0].intel_synced_at).not.toBeNull();
            expect(await pullIntel(P)).toBe('in');
            expect(whole()).toBe(2);
        });
    }
});

describe('a marker of theirs that we do not have', () => {
    it('is remembered, and once it is ours a 15.8 partner is asked from the beginning, one time', async () => {
        says({ reports: [report(1), report(3, { limiting_markers: ['THEIRS', 'OURS', 'MORE'] })] });
        await pullIntel(P);
        expect(rows('alliance_peers')[0].intel_markers_missing).toEqual(['THEIRS', 'MORE']);
        forgetHeld();
        rows('security_limiting_markers').push({ ...org, id: 2, code: 'THEIRS' });
        await pullIntel(P);
        expect(rows('alliance_peers')[0].intel_markers_missing).toEqual(['MORE']);
        says({});
        await pullIntel(P);
        expect(whole()).toBe(2);
        rows('security_limiting_markers').push({ ...org, id: 3, code: 'MORE' });
        says({ reports: [report(3, { limiting_markers: ['THEIRS', 'OURS', 'MORE'] })] });
        await pullIntel(P); await pullIntel(P);
        expect(rows('intel_reports').map((r) => r.external_id)).toEqual([id(1), id(3)]);
        expect([whole(), rows('alliance_peers')[0].intel_markers_missing]).toEqual([3, []]);
    });
    it('is one of a hundred at the most', async () => {
        says({ reports: Array.from({ length: 30 }, (_, i) => report(i, { limiting_markers: Array.from({ length: 10 }, (__, j) => `C${i}-${j}`) })) });
        await pullIntel(P);
        expect(rows('alliance_peers')[0].intel_markers_missing).toHaveLength(100);
    });
});

describe('what the partner lists and we never had', () => {
    it('is asked for from the beginning once, and not for ever', async () => {
        says({ reports: [], current: { reports: [id(1), id(2)], warrants: [], bulletins: [] } });
        await pullIntel(P);
        expect(rows('alliance_peers')[0].intel_synced_at).toBeNull();
        says({ reports: [report(1)], current: { reports: [id(1), id(2)] } });
        for (let i = 0; i < 4; i += 1) await pullIntel(P);
        expect(rows('intel_reports').map((r) => r.external_id)).toEqual([id(1)]);
        expect(whole()).toBe(2);
    });
    it('not in the middle of its pages, and not for what we refuse', async () => {
        says({ reports: [report(1)], _meta: { fetchedAt: PAGE, more: true }, current: { reports: [id(1), id(2)] } });
        await pullIntel(P);
        expect(rows('alliance_peers')[0].intel_synced_at).toBe(PAGE);
        says({ reports: [report(2, { classification_level: 4 }), report(3, { limiting_markers: ['THEIRS'] })], current: { reports: [id(1), id(2), id(3)] } });
        expect(await pullIntel(P)).toBe('part');
        await pullIntel(P);
        expect(whole()).toBe(1);
        // A marker of ours by that name lets it in: then it is asked for
        rows('security_limiting_markers').push({ ...org, id: 2, code: 'THEIRS' });
        says({ current: { reports: [id(1), id(2), id(3)] } });
        await pullIntel(P);
        expect(rows('alliance_peers')[0].intel_synced_at).toBeNull();
    });
    it('a partner without a list is asked from the beginning until it has something', async () => {
        says({});
        await pullIntel(P); await pullIntel(P);
        expect(whole()).toBe(2);
        says({ reports: [report(1)] });
        await pullIntel(P); await pullIntel(P);
        expect(whole()).toBe(3);
    });
    it('and from the beginning when we let in more', async () => {
        rows('alliance_peers')[0].intel_synced_at = at;
        await updatePartner(P, { inboundMaxClearance: 0 });
        expect(rows('alliance_peers')[0].intel_synced_at).toBe(at);
        await updatePartner(P, { inboundMaxClearance: 2 });
        expect(rows('alliance_peers')[0].intel_synced_at).toBeNull();
    });
});

describe('a partner that is added again', () => {
    const at2 = { peerCode: 'a-code', label: '' };
    it('at the address of one that was deleted takes the number of what that one left', async () => {
        rows('alliance_peers').length = 0;
        rows('trusted_intel_feeds').push({ ...org, id: GONE, url: 'https://their.example', api_key: '', created_at: at });
        expect((await addPartner({ ...at2, baseUrl: 'their.example' })).partnerId).toBe(GONE);
    });
    it('at any other address is somebody new', async () => {
        rows('alliance_peers').length = 0;
        rows('trusted_intel_feeds').push({ ...org, id: GONE, url: 'https://their.example', api_key: '', created_at: at }, { ...org, id: id(4, 'b'), url: 'https://else.example', api_key: 'enc:a', created_at: at });
        expect((await addPartner({ ...at2, baseUrl: 'else.example' })).partnerId).not.toMatch(/^b0000000/);
    });
    it('from its own page at a new address is the same one, once we have parted', async () => {
        await expect(addPartner({ ...at2, baseUrl: 'moved.example', partnerId: P })).rejects.toThrow('End the partnership first');
        rows('alliance_peers')[0].status = 'Dissolved';
        expect((await addPartner({ ...at2, baseUrl: 'moved.example', partnerId: P })).partnerId).toBe(P);
        expect(rows('alliance_peers')).toMatchObject([{ base_url: 'https://moved.example', status: 'Pending', label: 'Them', channels: {} }]);
    });
    it('never takes the address of another entry', async () => {
        rows('alliance_peers').push(peer({ id: OTHER, base_url: 'https://other.example', status: 'Dissolved' }));
        await expect(addPartner({ ...at2, baseUrl: 'their.example', partnerId: OTHER })).rejects.toThrow('Another partner is on the list');
    });
    it('while it is paired is asked about first, and nothing is touched', async () => {
        await expect(pairWith({ ...at2, baseUrl: 'their.example' })).rejects.toThrow(PAIRED_WORDS('Them'));
        expect(rows('alliance_peers')[0]).toMatchObject({ status: 'Active', channels: { reports: true } });
    });
});
