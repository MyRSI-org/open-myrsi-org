import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

// =============================================================================
// ui-lows: How it works names no permission code on screen (it said gov:admin, gov:manage and operations:manage in slate
// code chips), and the house rule picker says a screen's name, never its raw key ('account').
// =============================================================================

const fmt = vi.hoisted(() => Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: { id: 7, roleId: 4, role: 'Member' } }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: new Proxy({}, { get: () => ({ enabled: true }) }) } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformIncidents: [], refreshPlatformNotices: vi.fn(async () => {}) }) }));

const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
const { HOUSE_RULE_SCREENS, houseRuleScreenLabel } = await import('../lib/help/houseRuleScreens');

afterEach(cleanup);

const PERMISSION_CODE = /\b[a-z_]+:[a-z_]+(?::[a-z_]+)*\b/;

describe('How it works speaks in words, not permission codes', () => {
    it('every note, every module on: no code chip and no line carries a permission code', () => {
        const { container } = render(<HowItWorksNotes />);
        expect(container.textContent).not.toMatch(/gov:admin|gov:manage|operations:manage/);
        const codes = Array.from(container.querySelectorAll('code'), (c) => c.textContent ?? '');
        expect(codes.filter((c) => PERMISSION_CODE.test(c))).toEqual([]);
        expect(container.textContent).toContain('A government administrator founds the government');
    });
});

describe('the house rule picker names each screen', () => {
    it("'account' reads as My account, never its key", () => {
        expect(HOUSE_RULE_SCREENS).toContain('account');
        const { container } = render(<select>{HOUSE_RULE_SCREENS.map((v) => <option key={v} value={v}>{houseRuleScreenLabel(v)}</option>)}</select>);
        expect(container.querySelector('option[value="account"]')?.textContent).toBe('My account');
    });
});
