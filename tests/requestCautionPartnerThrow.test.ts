// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The request detail's partner line is read on its own, after the caution verdict. A verdict or a window read that
// throws no longer takes the line with it, and the failure is logged by its code alone, never another service's words.
// Both reads fine: as before. The requester gets no line, as before. The REAL getRequestDetail on the alliance row
// store; the caution readers are stand-ins (their own rules: tests/requestAssessmentField, tests/requestCautionPartner).
// =============================================================================

const h = vi.hoisted(() => ({
    verdictThrows: false,
    partner: { state: 'not_checked' } as unknown,
    partnerCalls: 0,
    lines: [] as Array<{ msg: string; fields?: Record<string, unknown> }>,
}));

vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const rec = (): import('../lib/log').Logger => ({
        debug: () => undefined, info: () => undefined,
        warn: (msg, fields) => { h.lines.push({ msg, fields }); },
        error: (msg, fields) => { h.lines.push({ msg, fields }); },
        child: () => rec(),
    });
    return { ...actual, log: rec() };
});
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
    getOrgFeatures: (await import('./fixtures/allianceTermsWorld')).termFeatures,
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/requestCaution', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/requestCaution')>()),
    readRiskVerdict: async () => {
        if (h.verdictThrows) throw Object.assign(new Error('relation "intel_standings" leaked words'), { code: 'XX000' });
        return { state: 'not_checked' };
    },
    readWindowAssessments: async () => new Map(),
    // The detail reads the verdict and the window's word from one facts read (readDetailCaution, tests/requestAssessmentField).
    readDetailCaution: async () => {
        if (h.verdictThrows) throw Object.assign(new Error('relation "intel_standings" leaked words'), { code: 'XX000' });
        return { verdict: { state: 'not_checked' }, assessment: undefined };
    },
}));
vi.mock('../lib/db/alliances/reads/cautionPartner', () => ({
    readCautionPartner: async () => { h.partnerCalls += 1; return h.partner; },
}));

const { resetAllianceWorld, world, ORG_A, ROLE, U } = await import('./fixtures/allianceWorld');
const { seedAlliance } = await import('./fixtures/allianceTermsWorld');
const db = await import('../lib/db');
const { ServiceRequestStatus } = await import('../types');

const REQ = 'aaaaaaaa-1111-4111-8111-000000000001';
const DISPATCHER = { id: U.aSender, roleId: ROLE.memberA, permissions: ['request:dispatch', 'intel:view'], clearanceLevel: { level: 2 }, limitingMarkers: [] };
const REQUESTER = { id: U.aClient, roleId: ROLE.memberA, permissions: ['request:create'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const LINE = { state: 'checked', partners: [{ name: 'Azure Lantern Syndicate', code: 'AZURE', standing: 'ally', line: null, source: 'stamped' }] };

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
    h.verdictThrows = false;
    h.partner = LINE;
    h.partnerCalls = 0;
    h.lines = [];
    const at = '2026-10-10T00:00:00.000Z';
    (world.store.tables.service_requests ||= []).push({
        id: REQ, organization_id: ORG_A, client_id: U.aClient, service_type: 'Rescue', location: 'Daymar', description: 'x',
        status: ServiceRequestStatus.Submitted, urgency: 'High', threat_level: 'None', created_at: at, updated_at: at, rated: false,
        door: 'client_home', queued_reason: null, partner_org_id: null, partner_stamped_at: null,
    });
});

describe('the request detail\'s partner line', () => {
    it('the verdict read throwing: the partner line is still read and shown, and the log names the code alone', async () => {
        h.verdictThrows = true;
        const d = await db.getRequestDetail(ORG_A, REQ, DISPATCHER as never);
        expect(d?.cautionPartner).toEqual(LINE);
        h.partner = { state: 'not_checked' };
        expect((await db.getRequestDetail(ORG_A, REQ, DISPATCHER as never))?.cautionPartner).toEqual({ state: 'not_checked' });
        const failed = h.lines.filter((l) => /caution check failed/.test(l.msg));
        expect(failed.length).toBeGreaterThan(0);
        for (const l of failed) expect(l.fields).toEqual({ organizationId: ORG_A, requestId: REQ, code: 'XX000' });
        expect(JSON.stringify(h.lines)).not.toContain('leaked words');
    });

    it('both reads fine: the line as read', async () => {
        const d = await db.getRequestDetail(ORG_A, REQ, DISPATCHER as never);
        expect(d?.cautionPartner).toEqual(LINE);
        expect(h.lines.filter((l) => /caution/.test(l.msg))).toEqual([]);
    });

    it('the requester: no partner line, and the reader is never asked', async () => {
        const d = await db.getRequestDetail(ORG_A, REQ, REQUESTER as never);
        expect(d && 'cautionPartner' in d).toBe(false);
        expect(h.partnerCalls).toBe(0);
    });
});
