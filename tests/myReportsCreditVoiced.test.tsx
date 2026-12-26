import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { MyReportRow } from '../lib/support/myReports';

// =============================================================================
// The drawn pieces left (2/2): on My reports the reporter names themselves on the changelog, or stops, after filing, on a
// report that may still ship or did; "You're named on the entry" once its line is named. And what they backed: "You've voiced
// N things" with each card's state. A voiced answer that does not fit fails the page.
// =============================================================================

const h = vi.hoisted(() => ({ getMyReports: vi.fn(), rpc: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { getMyReports: h.getMyReports, rpc: h.rpc } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: null, hasPermission: () => false }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: [], rpcAction: vi.fn(async () => null), orgMeta: { clientRoleId: 9, features: {} } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

const MyReports = (await import('../components/views/account/MyReports')).default;

const AT = '2026-11-01T10:00:00.000Z';
const row = (over: Partial<MyReportRow>): MyReportRow => ({
    id: 'r-1', kind: 'bug', words: 'Ops calendar shows last week twice', screen: 'operations', build: '16.0.0', state: 'with_org',
    stateWords: null, blocking: false, creditOk: false, merged: false, untouched: false, valveOpen: false, lastMovedAt: AT, createdAt: AT,
    closedAt: null, closedBy: null, fixedIn: null, alreadyIn: false, namedOn: null, canAnswer: false, answered: false, hasFrame: false,
    ...over,
});
const page = (rows: MyReportRow[], voiced: unknown = null) => ({
    supportMine: rows, supportMineMeta: { cap: 50, returned: rows.length, saturated: false, oldestIncludedAt: null }, supportMineNext: null, supportVoiced: voiced,
});
const rowOf = (id: string) => document.querySelector(`[data-my-report="${id}"]`) as HTMLElement;

beforeEach(() => {
    h.getMyReports.mockReset();
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({ success: true, data: { success: true } });
});
afterEach(cleanup);


describe("My reports: what the member backed (\"You've voiced N things\")", () => {

    it('draws nothing while they back nothing', async () => {
        h.getMyReports.mockResolvedValue(page([row({ id: 'r-1' })], { count: 0, items: [] }));
        render(<MyReports isClient={false} />);
        await waitFor(() => expect(rowOf('r-1')).toBeTruthy());
        expect(document.querySelector('[data-my-voiced]')).toBeNull();
    });

    it("an answer that does not fit fails the page, never a shorter line", async () => {
        h.getMyReports.mockResolvedValue(page([row({ id: 'r-1' })], { count: 1, items: [{ threadId: 't-1', kind: 'ask', title: 'X', state: 'on_its_way', fixedIn: null }] }));
        render(<MyReports isClient={false} />);
        expect(await screen.findByText("Couldn't read your reports.")).toBeInTheDocument();
        expect(document.querySelector('[data-my-voiced]')).toBeNull();
    });
});
