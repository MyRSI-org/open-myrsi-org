import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { OrganizationalUnit, User } from '../types';

// =============================================================================
// The org chart opens EVERY unit's page, a restricted one included.
// =============================================================================

const h = vi.hoisted(() => ({
    me: null as User | null,
    permissions: [] as string[],
    units: [] as OrganizationalUnit[],
    viewUnitDetail: vi.fn(),
    addToast: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.permissions.includes(p) }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ units: h.units, unitsLanded: true, members: [], memberById: new Map() }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewUnitDetail: h.viewUnitDetail, viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));

const OrganisationView = (await import('../components/views/organisation/OrganisationView')).default;

const ALPHA: OrganizationalUnit = { id: 10, name: 'Alpha Wing' };
const RECON: OrganizationalUnit = { id: 12, name: 'Special Reconnaissance', isRestricted: true, leaderId: 3 };
const lead = { id: 3, name: 'Lt Raghunathan', unit: { id: 10, name: 'Alpha Wing' } } as unknown as User;
const outsider = { id: 5, name: 'Eve Shaw', unit: { id: 10, name: 'Alpha Wing' } } as unknown as User;

const openUnit = (name: string) => fireEvent.click(screen.getByText(name).closest('button') as HTMLButtonElement);

beforeEach(() => {
    h.permissions = [];
    h.units = [ALPHA, RECON];
    h.viewUnitDetail.mockReset();
    h.addToast.mockReset();
});
afterEach(cleanup);

describe('the org chart opens a restricted unit\'s page; the page is the gate', () => {
    it('an outsider without units:view_all opens it, with no toast', () => {
        h.me = outsider;
        render(<OrganisationView />);
        openUnit('Special Reconnaissance');
        expect(h.viewUnitDetail).toHaveBeenCalledWith(12);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('its lead, sitting in another unit, opens it too (the server admits the lead)', () => {
        h.me = lead;
        render(<OrganisationView />);
        openUnit('Special Reconnaissance');
        expect(h.viewUnitDetail).toHaveBeenCalledWith(12);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('an open unit opens as before', () => {
        h.me = outsider;
        render(<OrganisationView />);
        openUnit('Alpha Wing');
        expect(h.viewUnitDetail).toHaveBeenCalledWith(10);
    });
});
