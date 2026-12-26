import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { MyReportRow } from '../lib/support/myReports';

// =============================================================================
// A filing on the wire. Through the real apiService and the real reads, with fetch answering what the server sends: for an
// action the dispatcher's `{ success: true, data: <the handler's result> }` (api/services.ts), for `support_mine` the bare
// page (api/query.ts). A report the server stored reads as sent, never "Couldn't send it" (a member would send it again),
// and one sent from My reports' own button is in its list without a reload.
// =============================================================================

const h = vi.hoisted(() => ({
    addToast: vi.fn(),
    currentUser: { id: 105, name: 'Mira', roleId: 3, isDuty: false, clearanceLevel: { id: 2, level: 2, name: 'Protected' }, permissions: [] },
}));
vi.mock('../contexts/HIDPTTContext', () => ({ useHIDPTT: () => ({ isPTTActive: false }) }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ roles: [], orgMeta: { clientRoleId: 9 } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ activeView: 'profile' }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], shifts: [], myElement: null }) }));
// The picture is its own suite (captureRules, reviewMandatory); here the sheet draws none.
vi.mock('../components/help/report/useReportFrame', () => ({ useReportFrame: () => null }));

const { fileReport, fileAsk } = await import('../components/help/report/supportClient');
const { ReportSheetProvider } = await import('../components/help/report/ReportSheetHost');
const MyReports = (await import('../components/views/account/MyReports')).default;

interface Sent { method: string; url: string; action: string | null }
let sent: Sent[] = [];
let stored: MyReportRow[] = [];
let answer: { reportId: string; witnessed: boolean } = { reportId: '25d250e1-0000-4000-8000-000000000001', witnessed: false };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
    sent = [];
    stored = [];
    answer = { reportId: '25d250e1-0000-4000-8000-000000000001', witnessed: false };
    h.addToast.mockReset();
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(init.body) as { action: string; payload: { words: string; envelope: { screen?: { view: string } | null } } } : null;
        sent.push({ method: init?.method ?? 'GET', url, action: body?.action ?? null });
        if (url === '/api/services' && body) {
            // The handler stores the report; the dispatcher wraps its result.
            const at = new Date().toISOString();
            stored = [{
                id: answer.reportId, kind: body.action === 'support:file_ask' ? 'ask' : 'bug', words: body.payload.words,
                screen: body.payload.envelope.screen?.view ?? null, build: '16.0.0', state: 'with_org', stateWords: null, blocking: false,
                creditOk: false, merged: false, untouched: true, valveOpen: false, lastMovedAt: at, createdAt: at, closedAt: null,
                closedBy: null, fixedIn: null, alreadyIn: false, namedOn: null, canAnswer: false, answered: false, hasFrame: false,
            }, ...stored];
            return json({ success: true, data: answer });
        }
        if (url.startsWith('/api/query?target=state&subset=support_mine')) {
            return json({ supportMine: stored, supportMineMeta: { cap: 50, returned: stored.length, saturated: false, oldestIncludedAt: null }, supportMineNext: null });
        }
        return json({ message: 'Not found' }, 404);
    }));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('a filing on the wire', () => {
    it("lands the dispatcher's answer as sent, the report's id and whether it was a witness", async () => {
        await expect(fileReport({ words: 'Refuse does nothing', blocking: false, creditOk: false, envelope: { struck: [] } }))
            .resolves.toEqual({ reportId: answer.reportId, witnessed: false });
        answer = { ...answer, witnessed: true };
        await expect(fileAsk({ words: 'Minimum stock per item', whatInstead: null, creditOk: false, envelope: { struck: [] } }))
            .resolves.toEqual({ reportId: answer.reportId, witnessed: true });
        expect(sent).toEqual([
            { method: 'POST', url: '/api/services', action: 'support:file_report' },
            { method: 'POST', url: '/api/services', action: 'support:file_ask' },
        ]);
    });

    it("sent from My reports' own button: it says sent, never that it failed, and the new row is in the list", async () => {
        render(<ReportSheetProvider><MyReports isClient={false} /></ReportSheetProvider>);
        expect(await screen.findByText("You haven't reported anything yet.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
        const sheet = screen.getByRole('dialog', { name: 'Report a problem' });
        fireEvent.change(within(sheet).getByRole('textbox', { name: /What went wrong\?/ }), { target: { value: 'The board froze' } });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Send it' }));
        const list = await screen.findByRole('list', { name: "Things I've reported" });
        expect(within(list).getByText('The board froze')).toBeInTheDocument();
        expect(within(list).getByText('Nobody has opened it yet')).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByText("Couldn't send it. Try again.")).toBeNull();
        expect(h.addToast).toHaveBeenCalledWith("Sent to your org's admins", null, '', { variant: 'success' });
        expect(sent.filter((s) => s.action === 'support:file_report')).toHaveLength(1);
        expect(sent.filter((s) => s.url.includes('subset=support_mine'))).toHaveLength(2);
    });
});
