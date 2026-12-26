// Which channels a member can see follows Discord's own rule: the roles, then @everyone's overwrite, the roles' together, the member's own.
import { describe, it, expect } from 'vitest';
import { permissionsInChannel } from '../lib/discord';

const [GUILD, BOT_ROLE, STAFF_ROLE, BOT] = ['123456789012345678', '823456789012345678', '623456789012345678', '723456789012345678'];
const VIEW = 1n << 10n;
const SEND = 1n << 11n;

describe('permissionsInChannel', () => {
    const overwrites = [
        { id: GUILD, type: 0, allow: 0n, deny: VIEW | SEND },
        { id: BOT_ROLE, type: 0, allow: VIEW, deny: 0n },
        { id: STAFF_ROLE, type: 0, allow: SEND, deny: 0n },
    ];
    it.each<[string, bigint[], string[], string | null, typeof overwrites, bigint]>([
        ['@everyone is denied both', [], [], null, overwrites, 0n],
        ['a role that may view, views', [0n], [BOT_ROLE], BOT, overwrites, VIEW],
        ['two roles add up', [0n, 0n], [BOT_ROLE, STAFF_ROLE], BOT, overwrites, VIEW | SEND],
        ['a role that may not view, does not', [0n], [STAFF_ROLE], BOT, [{ id: STAFF_ROLE, type: 0, allow: 0n, deny: VIEW }], SEND],
        ['the member\'s own overwrite is the last word', [0n], [BOT_ROLE], BOT, [...overwrites, { id: BOT, type: 1, allow: 0n, deny: VIEW }], 0n],
    ])('%s', (_, roles, held, member, list, may) => {
        expect(permissionsInChannel(VIEW | SEND, roles, GUILD, held, member, list)).toBe(may);
    });
});
