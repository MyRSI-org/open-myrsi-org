import { describe, it, expect } from 'vitest';
import { stripSensitiveUserFields, stripSensitiveUserFieldsBulk, type RequesterContext } from '../lib/db/userFilters';
import type { User } from '../types';

// =============================================================================
// The net a member's dock is on is presence, not a roster fact
// =============================================================================
// `voiceChannelName` sat in ROSTER_SAFE_FIELDS, so every roster reader received every member's current
// net; including `radio-req-SR-…`, i.e. whose request's net they were on. It is the lease's
// write-through for a rollback only — the comms board reads who is on a net from LiveKit and the
// leases, by the hear rule, and Dispatch's move paints from the order's answer — so it goes back to the
// member themself alone, until 16.1 removes it.

const onRequestNet = {
    id: 7,
    name: 'Seven',
    role: 'Member',
    roleId: 3,
    permissions: ['request:accept'],
    voiceChannelName: 'radio-req-SR-K3F9QZ',
    discordId: 'discord-7',
} as unknown as User;

const requester = (id: number, permissions: string[]): RequesterContext => ({ id, role: 'Member', permissions });

describe("another member's net is withheld", () => {
    it.each([
        ['roster access', ['user:view:roster']],
        ['admin:access (a seeded Dispatcher default, never the gate)', ['admin:access']],
        ['admin:user:update', ['admin:user:update']],
        ['every staff read', ['operations:view', 'request:dispatch', 'intel:view', 'hr:view']],
        ['radio:manage (M04: a manager no longer reads it)', ['radio:manage']],
        ['comms:manage', ['comms:manage', 'request:dispatch']],
        ['no permission at all', []],
    ])('from a viewer holding %s', (_label, perms) => {
        const out = stripSensitiveUserFields(onRequestNet, requester(1, perms));
        expect(out).not.toHaveProperty('voiceChannelName');
    });

    it('from an unresolved requester', () => {
        expect(stripSensitiveUserFields(onRequestNet, null)).not.toHaveProperty('voiceChannelName');
    });
});

describe('it goes back to the member themself alone', () => {
    it('to the member themself', () => {
        expect(stripSensitiveUserFields(onRequestNet, requester(7, [])).voiceChannelName).toBe('radio-req-SR-K3F9QZ');
    });

    it('per row in the bulk roster: self sees theirs, nobody sees another\'s — a comms manager included', () => {
        const other = { ...onRequestNet, id: 8, voiceChannelName: 'radio-dispatch' } as unknown as User;
        const asMember = stripSensitiveUserFieldsBulk([onRequestNet, other], requester(7, ['user:view:roster']));
        expect(asMember.map((u) => u.voiceChannelName)).toEqual(['radio-req-SR-K3F9QZ', undefined]);
        expect(asMember[1]).not.toHaveProperty('voiceChannelName');

        const asManager = stripSensitiveUserFieldsBulk([onRequestNet, other], requester(1, ['radio:manage', 'comms:manage']));
        expect(asManager.map((u) => u.voiceChannelName)).toEqual([undefined, undefined]);
    });
});
