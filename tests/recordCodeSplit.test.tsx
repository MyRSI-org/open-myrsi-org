import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';

// =============================================================================
// The `member-record` page's static code holds neither your own surface (MeView), nor the Manage tab's tools (ManagePanel),
// nor the Awards tab's training record (AwardsTrainingRecord). Each is code of its own (recordCode.ts, through
// lib/preloadable.tsx), so a viewer opening another member's Overview downloads none of them.
//
// Measured here:
//   - the files MemberRecordView reaches through static imports: none of the three (was all three);
//   - the Manage tab is drawn from the verdict alone (manageVerdict.ts) while the panel's code is still on its way, and an
//     address naming it (`tab="manage"`) opens it, the panel drawn once its code is here;
//   - the tab's intent (a hover past HOVER_MS, a focus) asks for the panel's code and sends no request;
//   - a viewer with no staff permission gets no tab and the panel's code is never asked for.
// =============================================================================

const ROOT = resolve(__dirname, '..');
const ANN = 11;

/** Every file reached from `entry` through static value imports (an `import type` and an `import()` are not followed). */
function staticClosure(entry: string): Set<string> {
    const seen = new Set<string>();
    const walk = (file: string) => {
        if (seen.has(file)) return;
        seen.add(file);
        const src = readFileSync(file, 'utf8');
        const re = /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
        for (let m = re.exec(src); m; m = re.exec(src)) {
            if (m[1] || !m[2].startsWith('.')) continue;
            const base = resolve(dirname(file), m[2]);
            const hit = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((p) => existsSync(p) && !p.endsWith('/'));
            if (hit && /\.tsx?$/.test(hit)) walk(hit);
        }
    };
    walk(resolve(ROOT, entry));
    return seen;
}

const SPLIT_OUT = [
    'components/views/personnel/record/MeView.tsx',
    'components/views/personnel/record/ManagePanel.tsx',
    'components/views/academy/transcript/AwardsTrainingRecord.tsx',
];

describe("the record page's static code", () => {
    it('MemberRecordView reaches none of MeView, ManagePanel and AwardsTrainingRecord through static imports (0, was 3)', () => {
        const closure = staticClosure('components/views/personnel/record/MemberRecordView.tsx');
        // The walk itself is sound: the record and the tab's verdict are in it.
        expect(closure.has(resolve(ROOT, 'components/views/personnel/record/MemberRecord.tsx'))).toBe(true);
        expect(closure.has(resolve(ROOT, 'components/views/personnel/record/manageVerdict.ts'))).toBe(true);
        expect(SPLIT_OUT.filter((f) => closure.has(resolve(ROOT, f)))).toEqual([]);
    });

    it('DashboardApp names one `me` entry, the one the record draws for you (no second copy of its code)', () => {
        const app = readFileSync(resolve(ROOT, 'DashboardApp.tsx'), 'utf8');
        expect(app).toMatch(/const MeView = MeViewEntry;/);
        expect(app).not.toMatch(/import\('\.\/components\/views\/personnel\/record\/MeView'\)/);
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// The Manage tab with its tools' code held back
// ---------------------------------------------------------------------------------------------------------------------

const h = vi.hoisted(() => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    return {
        permissions: new Set<string>(),
        /** The panel's code was asked for (the dynamic import started). */
        panelAsked: 0,
        gate,
        release: () => release(),
    };
});

vi.mock('../components/views/personnel/record/ManagePanel', async () => {
    h.panelAsked += 1;
    await h.gate;
    return { default: () => <div data-testid="manage-panel">the tools</div> };
});
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [...h.permissions] },
        hasPermission: (p: string) => h.permissions.has(p),
        clearDuty: vi.fn(async () => undefined),
        syncCurrentUserRoles: vi.fn(),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: {} }, fetchUserDetail: vi.fn(async () => null), rpcAction: vi.fn(), refreshHR: vi.fn(), governmentsFeatureConfig: { enabled: false } }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [{ id: 11, name: 'Ann Able', roleId: 2 }, { id: 5, name: 'Pilot Five', roleId: 2 }], dutyMode: 'off', shiftFor: () => null,
        units: [], ranks: [], roles: [], securityClearances: [], limitingMarkers: [],
        updateUserRecord: vi.fn(), updateUserClearance: vi.fn(), refreshRoster: vi.fn(),
    }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrPositions: [], hrApplicants: [], hrTransfers: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn(), openAwardSingleCertModal: vi.fn(), openAwardSingleCommendModal: vi.fn(), openAddConductEntryModal: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => false) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openFinances: vi.fn(), openQuartermaster: vi.fn(), openPeopleOps: vi.fn() }) }));
vi.mock('../hooks/useOwnPages', () => ({ useOwnMoneyOpen: () => false, useOwnKitOpen: () => false }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;
const ManageMount = (await import('../components/views/personnel/record/ManageMount')).default;
const { manageTabIntent } = await import('../components/views/personnel/record/recordCode');
const { HOVER_MS } = await import('../lib/screenPreload');

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
    h.permissions = new Set();
    fetchSpy = vi.fn(recordFetch({ [ANN]: recordFor(ANN, 'Ann Able', { conduct: [] }) }));
    vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };

// The order matters: the panel's code is held until the last test lets it come.
describe('the Manage tab before its tools are here', () => {
    it('no staff permission: no Manage tab, and the panel is never asked for', async () => {
        render(<MemberRecord userId={ANN} manage={<ManageMount />} manageIntent={manageTabIntent} />);
        await screen.findByRole('heading', { level: 2 });
        await settle();
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(h.panelAsked).toBe(0);
    });

    it('the tab is drawn from the verdict alone, and its intent asks for the code only (no request)', async () => {
        h.permissions = new Set(['admin:user:update']);
        render(<MemberRecord userId={ANN} manage={<ManageMount />} manageIntent={manageTabIntent} />);
        await screen.findByRole('heading', { level: 2 });
        const tab = await screen.findByRole('tab', { name: 'Manage' });
        expect(h.panelAsked).toBe(0);
        const requests = fetchSpy.mock.calls.length;
        vi.useFakeTimers();
        fireEvent.pointerEnter(tab);
        act(() => { vi.advanceTimersByTime(HOVER_MS - 1); });
        expect(h.panelAsked).toBe(0);
        act(() => { vi.advanceTimersByTime(1); });
        vi.useRealTimers();
        await settle();
        expect(h.panelAsked).toBe(1);
        expect(fetchSpy.mock.calls.length).toBe(requests);
        expect(screen.queryByTestId('manage-panel')).toBeNull();
    });

    it('an address naming Manage opens it: the loading shape, then the panel once its code is here', async () => {
        h.permissions = new Set(['admin:user:update']);
        const onTab = vi.fn();
        render(<MemberRecord userId={ANN} manage={<ManageMount />} manageIntent={manageTabIntent} tab="manage" onTab={onTab} />);
        await screen.findByRole('heading', { level: 2 });
        const tab = await screen.findByRole('tab', { name: 'Manage' });
        expect(tab.getAttribute('aria-selected')).toBe('true');
        expect(document.querySelector('[data-manage][aria-busy="true"]')).not.toBeNull();
        expect(screen.queryByTestId('manage-panel')).toBeNull();
        await act(async () => { h.release(); await h.gate; });
        expect(await screen.findByTestId('manage-panel')).toBeTruthy();
        // Never corrected away while the panel's code came.
        expect(onTab).not.toHaveBeenCalled();
    });
});
