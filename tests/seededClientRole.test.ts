import { describe, it, expect } from 'vitest';
import { seededClientRole } from '../lib/db/common';

// The system Client role is placed by the seeder's own marker (is_system, named 'Client'), never by id order; (sweep): a
// renamed system Client is placed where the other three seeded names each sit on one of exactly four system roles.
// Anything else places none, and every Client gate fails closed on that.

const sys = (id: number, name: string) => ({ id, name, is_system: true });
const custom = (id: number, name: string) => ({ id, name, is_system: false });

describe('seededClientRole', () => {
    it('the system role named Client, wherever it sits in id order', () => {
        expect(seededClientRole([sys(1, 'Client'), sys(2, 'Member'), sys(3, 'Dispatcher'), sys(4, 'Admin')])).toEqual({ id: 1, name: 'Client' });
        expect(seededClientRole([sys(1, 'Member'), sys(2, 'Dispatcher'), sys(3, 'Admin'), sys(7, ' client ')])).toEqual({ id: 7, name: ' client ' });
    });

    it('a renamed system Client is the role left beside the other three seeded names, wherever it sits in id order', () => {
        expect(seededClientRole([sys(1, 'Customers'), sys(2, 'Member'), sys(3, 'Dispatcher'), sys(4, 'Admin')])).toEqual({ id: 1, name: 'Customers' });
        expect(seededClientRole([sys(1, 'Admin'), sys(2, 'Member'), sys(3, 'Dispatcher'), sys(4, 'Customers'), custom(5, 'Client')])).toEqual({ id: 4, name: 'Customers' });
    });

    it('never the lowest id, never a custom role merely named Client while the org has system roles', () => {
        expect(seededClientRole([sys(1, 'Customers'), sys(2, 'Crew'), sys(3, 'Dispatcher'), sys(4, 'Admin')])).toBeUndefined();
        expect(seededClientRole([sys(1, 'Customers'), sys(2, 'Member'), sys(3, 'Dispatcher'), sys(4, 'Admin'), sys(5, 'Pilots')])).toBeUndefined();
        expect(seededClientRole([sys(2, 'Member'), sys(3, 'Dispatcher'), sys(4, 'Admin'), custom(5, 'Client')])).toBeUndefined();
        expect(seededClientRole([])).toBeUndefined();
    });

    it('two system roles named Client place none (ambiguous fails closed)', () => {
        expect(seededClientRole([sys(1, 'Client'), sys(2, 'Member'), sys(3, 'Dispatcher'), sys(4, 'Admin'), sys(9, 'CLIENT')])).toBeUndefined();
    });

    it('an org from before the is_system flag: the one role named Client', () => {
        expect(seededClientRole([custom(3, 'Member'), custom(4, 'Client'), custom(5, 'Admin')])).toEqual({ id: 4, name: 'Client' });
        expect(seededClientRole([custom(3, 'Member'), custom(5, 'Admin')])).toBeUndefined();
    });
});
