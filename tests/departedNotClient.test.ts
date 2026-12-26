// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A departed member sits on the Client role but is NOT a client
// =============================================================================
// They leave Console › People › Clients (splitPeople, over the roster the console reads) and every client count:
// the portal overview's countOrgClients here, the console's capacity count (tests/consoleHome.test.ts) and the
// analytics' clients figure (tests/consoleAnalytics.test.ts), each fixture carrying a departed client its count leaves out.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());

const { resetWorld } = await import('./fixtures/departureWorld');
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { splitPeople } = await import('../components/views/admin/console/people/peopleModel');
import type { User } from '../types';

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-departed-${++n}`;
    resetWorld(ORG);
});

describe('the Clients register (splitPeople)', () => {
    const person = (id: number, roleId: number, departedAt: string | null = null) =>
        ({ id, roleId, name: `P${id}`, departedAt } as unknown as User);
    it('a departed member is in neither list; a live client and a member stay where they were', () => {
        const split = splitPeople([person(1, ROLE.client), person(2, ROLE.client, '2026-10-03T12:00:00.000Z'), person(3, ROLE.member)], ROLE.client);
        expect(split?.clients.map((u) => u.id)).toEqual([1]);
        expect(split?.members.map((u) => u.id)).toEqual([3]);
    });
});
