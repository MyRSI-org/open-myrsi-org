import { beforeEach, describe, expect, it, vi } from 'vitest';

// Who still gets in while the site is closed: the Admin role on a live member row, and nobody on a doubt.
const h = vi.hoisted(() => ({ verifyToken: vi.fn(), liveMemberRoleId: vi.fn(), isAdminRole: vi.fn() }));
vi.mock('../lib/auth', async (orig) => ({ tokenMemberBinding: (await orig<typeof import('../lib/auth')>()).tokenMemberBinding, verifyToken: h.verifyToken }));
vi.mock('../lib/db', () => ({ liveMemberRoleId: h.liveMemberRoleId }));
vi.mock('../lib/db/clearanceGrant', () => ({ holdsSystemAdminRole: h.isAdminRole }));

import { MAINTENANCE_READ_BOUND_MS, passesMaintenance } from '../lib/maintenanceAdmin';

beforeEach(() => {
    h.verifyToken.mockReset().mockReturnValue({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
    h.liveMemberRoleId.mockReset().mockResolvedValue(1);
    h.isAdminRole.mockReset().mockImplementation(async (_org: string, role: unknown) => role === 1);
});

describe('passesMaintenance', () => {
    it('the Admin role on the row the token was signed for passes', async () => {
        expect(await passesMaintenance('tok')).toBe(true);
        expect(h.liveMemberRoleId).toHaveBeenCalledWith(5, { memberCreatedAt: '2026-01-01T00:00:00+00:00' });
    });
    it('no token, a token that is not ours, another role, and a member who is gone do not', async () => {
        for (const none of [undefined, null, '']) expect(await passesMaintenance(none)).toBe(false);
        h.liveMemberRoleId.mockResolvedValue(2);
        expect(await passesMaintenance('tok')).toBe(false);
        h.liveMemberRoleId.mockResolvedValue(null);
        expect(await passesMaintenance('tok')).toBe(false);
        h.verifyToken.mockReturnValue(null);
        expect(await passesMaintenance('tok')).toBe(false);
    });
    it('a read that fails or never answers holds, and never throws', async () => {
        h.liveMemberRoleId.mockRejectedValue(new Error('down'));
        expect(await passesMaintenance('tok')).toBe(false);
        h.liveMemberRoleId.mockResolvedValue(1);
        h.isAdminRole.mockRejectedValue(new Error('down'));
        expect(await passesMaintenance('tok')).toBe(false);
        vi.useFakeTimers();
        try {
            h.isAdminRole.mockReturnValue(new Promise(() => undefined));
            const asked = passesMaintenance('tok');
            await vi.advanceTimersByTimeAsync(MAINTENANCE_READ_BOUND_MS + 1);
            expect(await asked).toBe(false);
        } finally { vi.useRealTimers(); }
    });
});
