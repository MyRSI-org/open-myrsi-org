// The door every change of a member's rights goes through tells the alliances on myrsi.org (lib/db/commsCutSignal.ts).
import { beforeEach, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ told: [] as unknown[], throws: false }));
vi.unmock('../lib/db/commsCutSignal.js');
vi.mock('../lib/commsCut.js', () => ({ cutOffMembers: async () => {}, checkOrgNets: async () => {} }));
vi.mock('../lib/live/recheck.js', () => ({ onCutOff: async () => {}, onOrgCheck: async () => {} }));
vi.mock('../lib/myrsiAlly/memberGone.js', () => ({ myrsiRightsChanged: async (ids: unknown) => { w.told.push(ids); if (w.throws) throw new Error('away'); } }));
import { signalCutOff, signalOrgCheck, type CommsCutReason } from '../lib/db/commsCutSignal';

beforeEach(() => { w.told = []; w.throws = false; });
const settled = () => new Promise((ok) => { setTimeout(ok, 30); });

it.each(['role_change', 'role_permissions', 'office_grant', 'clearance', 'departure', 'removed', 'banned'] as CommsCutReason[])('%s', async (reason) => {
    signalCutOff('org', [7, 7, 8], reason);
    await vi.waitFor(() => expect(w.told).toEqual([[7, 8]]));
});
it('a role changed for everybody', async () => {
    signalOrgCheck('org', 'role_permissions');
    await vi.waitFor(() => expect(w.told).toEqual([null]));
});
it('a move that changes no right is none of theirs', async () => {
    signalCutOff('org', 7, 'unit_move');
    signalOrgCheck('org', 'module_off');
    await settled();
    expect(w.told).toEqual([]);
});
it('what fails behind it never reaches the write', async () => {
    w.throws = true;
    expect(() => signalCutOff('org', 7, 'departure')).not.toThrow();
    await settled();
    expect(w.told).toEqual([[7]]);
});
