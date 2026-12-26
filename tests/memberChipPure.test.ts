import { describe, it, expect } from 'vitest';
import { toChipData, tenureWords } from '../lib/memberChip';
import { UserRole, ConductRecordType, type User } from '../types';

// WHY THIS FILE EXISTS
// --------------------
// The member chip is the one rendering of a person, and it renders MemberChipData only. toChipData
// is its allowlist: rebuilt literally, key by key and level by level, so a field the chip may not
// show cannot reach it even when the source User carries it. The deep key scan below walks every
// nested key of the result against the allowlist, with a source object that carries every sensitive
// field a roster or self User can carry.

/** Every key path the chip data may contain. */
const ALLOWED_PATHS = new Set([
    'id', 'name', 'avatarUrl', 'callsign',
    'rank', 'rank.name', 'rank.iconUrl',
    'unit', 'unit.id', 'unit.name',
    'position', 'position.name',
    'tenureSince',
]);

const keyPaths = (v: unknown, prefix = ''): string[] => {
    if (v === null || typeof v !== 'object') return [];
    return Object.entries(v as Record<string, unknown>).flatMap(([k, child]) => {
        const path = prefix ? `${prefix}.${k}` : k;
        return [path, ...keyPaths(child, path)];
    });
};

/** A User carrying every field a chip must never show. */
const loaded = (): User => ({
    id: 7,
    discordId: '123456789012345678',
    name: 'Tess Aldren',
    displayName: 'Tess Aldren',
    discordName: 'tess#0001',
    avatarUrl: 'https://cdn.example/tess.png',
    rsiHandle: 'TessA',
    role: UserRole.Admin,
    roleId: 1,
    rank: { id: 3, name: 'Lieutenant', iconUrl: 'https://cdn.example/lt.png', sortOrder: 4 },
    unit: {
        id: 9, name: 'Vanguard', parentUnitId: 2, leaderId: 7, motto: 'First in', isRestricted: true,
        leader: { id: 7, name: 'Tess Aldren', reputation: 91, discordId: 'x' } as unknown as User,
    // A member read carries the unit's id and name alone (User['unit']); the rest stays here so the chip is shown it.
    } as User['unit'],
    position: { id: 5, name: 'Wing Lead', description: 'Leads a wing', department: 'Ops' },
    positions: [{ id: 5, name: 'Wing Lead', description: 'Leads a wing', department: 'Ops' }, { id: 6, name: 'Recruiter' }],
    reputation: 91,
    isDuty: true,
    isAffiliate: true,
    isVip: true,
    permissions: ['admin:access', 'user:view:roster'],
    createdAt: '2021-07-14T10:00:00Z',
    adminNotes: 'watch this one',
    personnelNotes: 'probation review due',
    clearanceLevel: { id: 2, level: 4, name: 'Secret' },
    limitingMarkers: [{ id: 1, name: 'Crypto', code: 'CRY' }],
    specializations: [{ id: 1, name: 'Medic' }],
    certifications: [{ id: 1, name: 'Pilot' }],
    commendations: [{ id: 1, name: 'Valour', reason: 'citation text' }],
    conductRecord: [{ id: 1, type: ConductRecordType.Warning, reason: 'late', createdAt: '2026-01-01', enteredBy: { id: 2 } as unknown as User }],
    rsiHandlePending: 'TessB',
    rsiVerificationCode: 'VERIFY-123',
    jobTitle: 'Wing Commander',
    voiceChannelName: 'radio-ops',
    tokensValidFrom: '2026-01-01T00:00:00Z',
    timezone: 'Europe/London',
    dateFormat: 'iso_24h',
    homeLayout: null,
    callsign: 'Ace',
    // A key the User type no longer has that a stale row could still carry.
    ...({ averageRating: 4.5 } as object),
    organizationId: 'org-1',
    organization_id: 'org-1',
    auth_user_id: 'auth-uid',
    probationStart: '2026-01-01',
    probationEnd: '2026-03-01',
    tenureStartDate: '2021-05-01T00:00:00Z',
});

describe('toChipData', () => {
    it('carries only the chip keys, at every depth', () => {
        const chip = toChipData(loaded());
        const paths = keyPaths(chip);
        const stray = paths.filter(p => !ALLOWED_PATHS.has(p));
        expect(stray).toEqual([]);
        expect(paths.length).toBeGreaterThan(8);
    });

    it('keeps no value from a sensitive field, anywhere', () => {
        const json = JSON.stringify(toChipData(loaded()));
        for (const secret of ['123456789012345678', 'watch this one', 'probation review due', 'VERIFY-123', 'Europe/London', 'radio-ops', 'admin:access', 'Secret', 'citation text', 'auth-uid', '91', '4.5', 'Wing Commander', 'First in']) {
            expect(json, secret).not.toContain(secret);
        }
    });

    it('is the chip data, exactly', () => {
        expect(toChipData(loaded())).toEqual({
            id: 7,
            name: 'Tess Aldren',
            avatarUrl: 'https://cdn.example/tess.png',
            callsign: 'Ace',
            rank: { name: 'Lieutenant', iconUrl: 'https://cdn.example/lt.png' },
            unit: { id: 9, name: 'Vanguard' },
            position: { name: 'Wing Lead' },
            tenureSince: '2021-05-01T00:00:00Z',
        });
    });

    it('an absent field is null, and tenure falls back to the day they joined', () => {
        expect(toChipData({ id: 3, name: 'New Member', createdAt: '2026-09-01T00:00:00Z' })).toEqual({
            id: 3, name: 'New Member', avatarUrl: null, callsign: null, rank: null, unit: null, position: null,
            tenureSince: '2026-09-01T00:00:00Z',
        });
        expect(toChipData({ id: 3, name: 'X', avatarUrl: '', callsign: '  ', tenureStartDate: null }).tenureSince).toBeNull();
    });
});

describe('tenureWords', () => {
    const NOW = new Date('2026-09-26T12:00:00Z');

    it.each([
        ['2026-09-26T12:00:00Z', '0 days'],
        ['2026-09-25T12:00:00Z', '1 day'],
        ['2026-09-10T00:00:00Z', '16 days'],
        ['2026-08-27T00:00:00Z', '30 days'],
        ['2026-08-26T00:00:00Z', '1 month'],
        ['2026-03-01T00:00:00Z', '6 months'],
        ['2025-09-27T00:00:00Z', '11 months'],
        ['2025-09-26T00:00:00Z', '1y 0m'],
        ['2021-07-14T10:00:00Z', '5y 2m'],
        ['2030-01-01T00:00:00Z', '0 days'],
    ])('since %s is %s', (since, words) => {
        expect(tenureWords(since, NOW)).toBe(words);
    });

    it('takes the caller\'s clock as a number too', () => {
        expect(tenureWords('2021-07-14T10:00:00Z', NOW.getTime())).toBe('5y 2m');
    });

    it('a missing or unreadable date has no words', () => {
        expect(tenureWords(null, NOW)).toBeNull();
        expect(tenureWords(undefined, NOW)).toBeNull();
        expect(tenureWords('', NOW)).toBeNull();
        expect(tenureWords('not a date', NOW)).toBeNull();
        expect(tenureWords('2021-07-14', new Date('nope'))).toBeNull();
    });
});
