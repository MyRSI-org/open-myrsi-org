import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripSensitiveUserFields, stripSensitiveUserFieldsBulk, RequesterContext } from '../lib/db/userFilters';
import { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } from '../lib/db/seeder';
import type { User } from '../types';

// =============================================================================
// Staff-to-staff roster minimisation
// =============================================================================
//
// `permissions` and `clearanceLevel` used to sit in ROSTER_SAFE_FIELDS, i.e. every
// member of the org received them for every OTHER member. Insider threat is in
// scope, so "staff" is not treated as one trust level:
//
//   permissions    — the full array is an ESCALATION TARGET MAP (who holds
//                    admin:access, who manages clearances, who moves money).
//   clearanceLevel — joined to the clearance ladder it is a compartmentalisation
//                    map. The ladder is already gated on STAFF_VIEW_PERMS, so
//                    leaving the per-member half open made that gate half a boundary.
//
// Nothing pinned the old behaviour, so nothing would have caught it coming back.

const target = {
    id: 7,
    name: 'Target Seven',
    role: 'Member',
    roleId: 3,
    permissions: ['admin:access', 'finance:manage', 'hr:recruiter'],
    clearanceLevel: { id: 2, level: 3, name: 'SECRET' },
    reputation: 40,
    discordId: 'discord-7',
    adminNotes: 'do not promote',
    personnelNotes: 'notes',
    conductRecord: [{ id: 1 }],
    limitingMarkers: [{ id: 3, code: 'NOFORN' }],
    rsiVerificationCode: 'CODE-7',
} as unknown as User;

const requester = (id: number, permissions: string[]): RequesterContext =>
    ({ id, role: 'Member', permissions });

describe('permissions never reach another member', () => {
    it('is withheld from a plain staff viewer', () => {
        const out = stripSensitiveUserFields(target, requester(1, ['user:view:roster']));
        expect(out).not.toHaveProperty('permissions');
    });

    it('is withheld even from hr:view + admin:user:manage_clearance', () => {
        // There is no perm that buys another member's permission array.
        const out = stripSensitiveUserFields(target, requester(1, ['hr:view', 'admin:user:manage_clearance', 'admin:access']));
        expect(out).not.toHaveProperty('permissions');
    });

    it('SELF keeps it — SessionContext detects a promotion by comparing it', () => {
        // Load-bearing since the zero-roster change: for a caller with no roster the
        // self-detail fetch is the ONLY identity-reconciliation path, and it compares
        // permissions. Withholding it here would freeze their access level.
        const out = stripSensitiveUserFields(target, requester(7, []));
        expect(out.permissions).toEqual(['admin:access', 'finance:manage', 'hr:recruiter']);
    });

    it('a null requester (unauthenticated / unresolved) gets nothing', () => {
        const out = stripSensitiveUserFields(target, null);
        expect(out).not.toHaveProperty('permissions');
        expect(out).not.toHaveProperty('clearanceLevel');
    });
});

// No screen shows or sets a job title, so a value left from v15 is sent to nobody.
describe('jobTitle is on nobody\'s wire', () => {
    const titled = { ...target, jobTitle: 'Old v15 title' } as User;
    it.each([
        ['another member', requester(1, ['user:view:roster'])],
        ['an admin:user:update holder', requester(1, ['admin:user:update', 'admin:access'])],
        ['the member themself', requester(7, [])],
        ['nobody resolved', null],
    ])('%s', (_who, asks) => {
        expect(stripSensitiveUserFields(titled, asks)).not.toHaveProperty('jobTitle');
    });

    it('nor inside a record that embeds a person, and the roster never reads the column', async () => {
        const { minifyUser } = await import('../lib/db/mappers');
        expect(JSON.stringify(minifyUser(titled))).not.toContain('Old v15 title');
        const users = await import('../lib/db/users');
        expect(users.ROSTER_SELECT).not.toContain('job_title');
    });
});

describe('clearanceLevel is gated to the surfaces that render it', () => {
    it('is withheld from a viewer with only roster access', () => {
        const out = stripSensitiveUserFields(target, requester(1, ['user:view:roster']));
        expect(out).not.toHaveProperty('clearanceLevel');
    });

    it('rides for admin:user:manage_clearance (AdminUserDetailView)', () => {
        const out = stripSensitiveUserFields(target, requester(1, ['admin:user:manage_clearance']));
        expect(out.clearanceLevel).toEqual({ id: 2, level: 3, name: 'SECRET' });
    });

    // But hr:view, operations:view and intel:view are ALL seeded to every default Member
    // (lib/db/seeder.ts MEMBER_DEFAULT_PERMS), so the pin meant every member read every member's
    // clearance off the roster — the compartmentalisation map this gate exists to withhold. That
    // view is deleted; the member record renders the clearance section only when the strip left
    // it. Pass [#1b]/[#1n]: clearance to "any member — NO".
    it.each(['hr:view', 'operations:view', 'intel:view'])(
        'is withheld from %s — a seeded Member default, so it would reach every member',
        (perm) => {
            const out = stripSensitiveUserFields(target, requester(1, [perm]));
            expect(out).not.toHaveProperty('clearanceLevel');
        },
    );

    it.each([
        'hr:recruiter', 'hr:manager', 'hr:admin',          // the HR case file's vetting
        'request:dispatch', 'request:triage',                // the dispatch MDT rap sheet
        'operations:manage',                                 // seating people on clearance-gated ops
    ])(
        'rides for %s — a surface that acts on someone else\'s clearance',
        (perm) => {
            const out = stripSensitiveUserFields(target, requester(1, [perm]));
            expect(out.clearanceLevel).toEqual({ id: 2, level: 3, name: 'SECRET' });
        },
    );

    it('a stock Member\'s whole default set still does not buy it', () => {
        const MEMBER = ['user:view:roster', 'user:toggle_duty', 'request:accept', 'hr:view', 'operations:view', 'intel:view', 'warrant:view', 'wiki:view'];
        const out = stripSensitiveUserFields(target, requester(1, MEMBER));
        expect(out).not.toHaveProperty('clearanceLevel');
    });

    it('is STILL withheld from roster-only access — that is the whole point', () => {
        const out = stripSensitiveUserFields(target, requester(1, ['user:view:roster', 'user:toggle_duty']));
        expect(out).not.toHaveProperty('clearanceLevel');
    });

    it('rides for SELF', () => {
        const out = stripSensitiveUserFields(target, requester(7, []));
        expect(out.clearanceLevel).toEqual({ id: 2, level: 3, name: 'SECRET' });
    });
});

describe('the surrounding allowlist still behaves', () => {
    it('keeps the roster-safe fields a picker actually needs', () => {
        const out = stripSensitiveUserFields(target, requester(1, ['user:view:roster']));
        expect(out.id).toBe(7);
        expect(out.name).toBe('Target Seven');
        expect(out.role).toBe('Member');
        expect(out.roleId).toBe(3);
        // This pinned a MEMBER subject's reputation on every roster row. The org's view of a
        // customer; so it now rides only for a Client subject (below) and for self.
        expect(out).not.toHaveProperty('reputation');
    });

    it('still withholds the pre-existing gated fields', () => {
        const out = stripSensitiveUserFields(target, requester(1, ['user:view:roster']));
        expect(out.discordId).toBe('');
        expect(out).not.toHaveProperty('adminNotes');
        expect(out).not.toHaveProperty('personnelNotes');
        expect(out).not.toHaveProperty('conductRecord');
        expect(out).not.toHaveProperty('limitingMarkers');
        expect(out).not.toHaveProperty('rsiVerificationCode');
    });

    it('is an allowlist REBUILD, so a future column cannot leak by default', () => {
        const withNewColumn = { ...target, someFutureSecret: 'leaked' } as unknown as User;
        const out = stripSensitiveUserFields(withNewColumn, requester(1, ['hr:view', 'admin:access']));
        expect(out).not.toHaveProperty('someFutureSecret');
    });

    it('bulk applies the same rule per row, including the self row', () => {
        const other = { ...target, id: 9 } as unknown as User;
        const [selfRow, otherRow] = stripSensitiveUserFieldsBulk([target, other], requester(7, ['hr:view']));
        expect(selfRow.permissions).toBeDefined();
        expect(otherRow).not.toHaveProperty('permissions');
    });
});

// =============================================================================
// What a member's row carries about them, and what it no longer does
// =============================================================================
describe('reputation is a Client\'s, and rides only where the Client role says so', () => {
    const CLIENT_ROLE = 1;
    const clientSubject = { ...target, id: 8, roleId: CLIENT_ROLE, role: 'Client', reputation: 12 } as unknown as User;

    // A roster-only viewer got every Client's score, so every member's browser held every
    // customer's standing. It now goes only to the staff who act on it (CLIENT_REPUTATION_PERMS).
    // The request band beside a Client's handle rides the request embed, not the roster.
    it('a Client subject\'s reputation does NOT ride to a roster-only viewer', () => {
        const out = stripSensitiveUserFields(clientSubject, requester(1, ['user:view:roster']), { clientRoleId: CLIENT_ROLE });
        expect(out).not.toHaveProperty('reputation');
    });

    it.each([
        'admin:view:clients',             // the Clients register
        'admin:user:adjust_reputation',   // the rating adjustment
        'hr:recruiter', 'hr:manager', 'hr:admin', // the HR case file (a Client applicant)
        'request:dispatch',               // the dispatch MDT rap sheet
    ])('a Client subject\'s reputation rides for %s, a surface that acts on a customer\'s standing', (perm) => {
        const out = stripSensitiveUserFields(clientSubject, requester(1, [perm]), { clientRoleId: CLIENT_ROLE });
        expect(out.reputation).toBe(12);
    });

    it.each([
        ['a stock Member\'s whole default set', MEMBER_DEFAULT_PERMS],
        ['request:accept + request:complete (a responder)', ['request:accept', 'request:complete']],
        ['request:triage (it reads the request embed, not the roster)', ['request:triage']],
        ['hr:view (a Member default)', ['hr:view']],
    ])('a Client subject\'s reputation does not ride for %s', (_label, perms) => {
        expect(MEMBER_DEFAULT_PERMS.length, 'vacuity: the Member defaults were read').toBeGreaterThan(5);
        const out = stripSensitiveUserFields(clientSubject, requester(1, [...perms]), { clientRoleId: CLIENT_ROLE });
        expect(out).not.toHaveProperty('reputation');
    });

    it('a stock Dispatcher still reads it (nothing a Dispatcher or Admin sees changes)', () => {
        const out = stripSensitiveUserFields(clientSubject, requester(1, [...DISPATCHER_DEFAULT_PERMS]), { clientRoleId: CLIENT_ROLE });
        expect(out.reputation).toBe(12);
    });

    it('a reader permission still buys no MEMBER subject\'s reputation', () => {
        const out = stripSensitiveUserFields(target, requester(1, ['admin:view:clients', 'request:dispatch']), { clientRoleId: CLIENT_ROLE });
        expect(out).not.toHaveProperty('reputation');
    });

    it('a member subject\'s does not, whatever the viewer holds', () => {
        const out = stripSensitiveUserFields(target, requester(1, ['admin:access', 'admin:user:update', 'hr:admin']), { clientRoleId: CLIENT_ROLE });
        expect(out).not.toHaveProperty('reputation');
    });

    it('an unknown Client role id gives nobody else any reputation (fail closed), and no ctx is the same', () => {
        expect(stripSensitiveUserFields(clientSubject, requester(1, ['admin:view:clients']), { clientRoleId: null })).not.toHaveProperty('reputation');
        expect(stripSensitiveUserFields(clientSubject, requester(1, ['admin:view:clients']))).not.toHaveProperty('reputation');
    });

    it('SELF keeps their own reputation (the request form\'s floor, the Clients home card)', () => {
        expect(stripSensitiveUserFields(target, requester(7, []), { clientRoleId: CLIENT_ROLE }).reputation).toBe(40);
        expect(stripSensitiveUserFields(target, requester(7, [])).reputation).toBe(40);
    });

    it('the bulk strip passes the ctx to every row', () => {
        const [member, client] = stripSensitiveUserFieldsBulk([target, clientSubject], requester(1, ['admin:view:clients']), { clientRoleId: CLIENT_ROLE });
        expect(member).not.toHaveProperty('reputation');
        expect(client.reputation).toBe(12);
    });
});

// =============================================================================
// Fold 3 — probation dates: the member, HR and whoever edits members
// =============================================================================
describe('probation dates go only to the member, HR\'s rungs and admin:user:update', () => {
    const onProbation = { ...target, probationStart: '2026-09-01', probationEnd: '2026-10-01' } as unknown as User;

    it('a stock Member\'s whole default set reads neither date', () => {
        expect(MEMBER_DEFAULT_PERMS.length, 'vacuity: the Member defaults were read').toBeGreaterThan(5);
        const out = stripSensitiveUserFields(onProbation, requester(1, [...MEMBER_DEFAULT_PERMS]));
        expect(out).not.toHaveProperty('probationStart');
        expect(out).not.toHaveProperty('probationEnd');
    });

    it('hr:view alone reads neither (a Member default, not a staff read gate)', () => {
        const out = stripSensitiveUserFields(onProbation, requester(1, ['hr:view']));
        expect(out).not.toHaveProperty('probationStart');
        expect(out).not.toHaveProperty('probationEnd');
    });

    it('a null requester reads neither', () => {
        const out = stripSensitiveUserFields(onProbation, null);
        expect(out).not.toHaveProperty('probationStart');
        expect(out).not.toHaveProperty('probationEnd');
    });

    it.each(['admin:user:update', 'hr:recruiter', 'hr:manager', 'hr:admin'])('%s reads both', (perm) => {
        const out = stripSensitiveUserFields(onProbation, requester(1, [perm]));
        expect(out.probationStart).toBe('2026-09-01');
        expect(out.probationEnd).toBe('2026-10-01');
    });

    it('SELF reads both, holding nothing', () => {
        const out = stripSensitiveUserFields(onProbation, requester(7, []));
        expect(out.probationStart).toBe('2026-09-01');
        expect(out.probationEnd).toBe('2026-10-01');
    });

    it('the bulk strip withholds a peer\'s dates and keeps the self row\'s', () => {
        const peer = { ...onProbation, id: 9 } as unknown as User;
        const [selfRow, peerRow] = stripSensitiveUserFieldsBulk([onProbation, peer], requester(7, ['hr:view', 'user:view:roster']));
        expect(selfRow.probationEnd).toBe('2026-10-01');
        expect(peerRow).not.toHaveProperty('probationEnd');
    });
});

describe('the member\'s own settings and the dead keys', () => {
    const withSettings = { ...target, timezone: 'Europe/London', dateFormat: 'iso_24h', averageRating: 4.7, callsign: 'Kestrel' } as unknown as User;

    it('timezone and date format are the member\'s own: self only (the IANA zone is a city)', () => {
        const peer = stripSensitiveUserFields(withSettings, requester(1, ['user:view:roster', 'admin:access', 'hr:admin']));
        expect(peer).not.toHaveProperty('timezone');
        expect(peer).not.toHaveProperty('dateFormat');
        const self = stripSensitiveUserFields(withSettings, requester(7, []));
        expect(self.timezone).toBe('Europe/London');
        expect(self.dateFormat).toBe('iso_24h');
    });

    it('averageRating is never on any row, self included', () => {
        expect(stripSensitiveUserFields(withSettings, requester(1, ['admin:access']))).not.toHaveProperty('averageRating');
        expect(stripSensitiveUserFields(withSettings, requester(7, []))).not.toHaveProperty('averageRating');
    });

    it('the callsign rides with the name', () => {
        expect(stripSensitiveUserFields(withSettings, requester(1, ['user:view:roster'])).callsign).toBe('Kestrel');
    });
});

// The two staff notes, each under its own rule (mayReadStaffNote), and a note's `[[` links (its projection,
// lib/db/staffNoteLinks.ts) only beside the note the strip keeps: a reader who may not read a note gets neither.
describe('the staff notes and their links', () => {
    const seg = (id: string) => [{ text: 'See ' }, { link: { kind: 'page', nid: 'nidAAAA0001', id, title: 'T' } }];
    const withLinks = { ...target, staffNoteLinks: { adminNotes: seg('a'), personnelNotes: seg('p') }, staffNoteLinksUnavailable: true } as unknown as User;

    it('admin notes go to admin:user:update alone (ladder-blind: admin:access buys none); personnel notes to the member and user:manage:personnel_notes', () => {
        expect(stripSensitiveUserFields(target, requester(1, ['admin:access', 'user:view:roster']))).not.toHaveProperty('adminNotes');
        expect(stripSensitiveUserFields(target, requester(1, ['admin:user:update'])).adminNotes).toBe('do not promote');
        expect(stripSensitiveUserFields(target, requester(1, ['admin:user:update']))).not.toHaveProperty('personnelNotes');
        expect(stripSensitiveUserFields(target, requester(1, ['user:manage:personnel_notes'])).personnelNotes).toBe('notes');
        const self = stripSensitiveUserFields(target, requester(7, []));
        expect(self.personnelNotes).toBe('notes');
        expect(self).not.toHaveProperty('adminNotes');
    });

    it("a note's links ride beside that note alone, and the unavailable mark only with a note's links", () => {
        const admin = stripSensitiveUserFields(withLinks, requester(1, ['admin:user:update']));
        expect(admin.staffNoteLinks).toEqual({ adminNotes: seg('a') });
        expect(admin.staffNoteLinksUnavailable).toBe(true);
        const self = stripSensitiveUserFields(withLinks, requester(7, []));
        expect(self.staffNoteLinks).toEqual({ personnelNotes: seg('p') });
        const none = stripSensitiveUserFields(withLinks, requester(1, ['user:view:roster', 'admin:access']));
        expect(none).not.toHaveProperty('staffNoteLinks');
        expect(none).not.toHaveProperty('staffNoteLinksUnavailable');
        expect(stripSensitiveUserFields(withLinks, null)).not.toHaveProperty('staffNoteLinks');
    });
});

// The scope parameter of hr:get_eligible_officers is CLIENT-SUPPLIED and indexes a
// server-side table of permission sets. It was first written as a plain object
// literal, which resolves inherited keys — so `constructor`, `__proto__`, `toString`
// and friends all returned a truthy value off Object.prototype and sailed past the
// `if (!wanted)` guard. It could not widen the permission set (none of those values
// is an array), but it skipped the denial AND the audit record for exactly the
// strings someone probing this parameter would send, then died as a TypeError.
describe('the eligibility scope guard fails closed', () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

    it('uses a Map, not an object literal, so lookups have no prototype chain', () => {
        const src = read('lib/db/hr.ts');
        expect(src).toMatch(/const HR_ELIGIBILITY_SCOPES = new Map</);
        expect(src).not.toMatch(/const HR_ELIGIBILITY_SCOPES:\s*Record</);
        // ...and a non-string payload never reaches the lookup at all.
        expect(src).toMatch(/typeof scope === 'string' \? HR_ELIGIBILITY_SCOPES\.get\(scope\) : undefined/);
    });

    it('demonstrates the bug class this avoids', () => {
        // Kept executable rather than described in prose: if someone "simplifies" the
        // Map back to an object literal, this is what they are reintroducing.
        const asObject: Record<string, readonly string[]> = { officer: ['hr:admin'] };
        expect(asObject['constructor']).toBeTruthy();       // guard would NOT fire
        expect(asObject['__proto__']).toBeTruthy();         // guard would NOT fire
        const asMap = new Map<string, readonly string[]>([['officer', ['hr:admin']]]);
        expect(asMap.get('constructor')).toBeUndefined();   // guard fires
        expect(asMap.get('__proto__')).toBeUndefined();     // guard fires
    });
});

// The two consumers that made this field impossible to remove: both did
// `members.filter(m => m.permissions.includes(...))` unguarded INSIDE a useMemo, so
// withholding it would have thrown a TypeError and unmounted HR rather than
// degrading. They now call hr:get_eligible_officers. If either comes back, the strip
// above turns into a white screen — so this is a real gate, not decoration.
describe('no client surface dereferences another member\'s permissions', () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
    const stripComments = (s: string) => s.replace(/\/\/[^\n\r]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

    it.each([
        'components/modals/hr/ScheduleInterviewModal.tsx',
    ])('%s does not read m.permissions', (file) => {
        const src = stripComments(read(file));
        expect(src).not.toMatch(/\bm\.permissions\b/);
        expect(src).toMatch(/hr:get_eligible_officers/);
    });
});

// The roster reads no column the list select does not, and carries a role's grants only server-side. Its select
// (ROSTER_SELECT) is the list select word for word with the role's grants taken out; the grants are read once per role
// under their own alias (ROSTER_ROLE_GRANTS_SELECT) and set on each row before toUser, so `permissions` is computed as
// before and stripped as before (above): the field this file withholds is never on another member's row.
describe('The roster\'s select is the list select less the role\'s grants, and nothing more', async () => {
    const users = await import('../lib/db/users');
    const { ROLE_GRANTS_LIST, ROSTER_GRANTS_ALIAS } = await import('../lib/db/roleGrantsSelect');
    const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

    it('ROSTER_SELECT equals USER_LIST_SELECT_QUERY with `, role_permissions(...)` cut from the role embed and the never-read columns cut', () => {
        // `deleted_at` (null under the roster's own filter) and `tokens_valid_from` (the strip sends it to nobody) are no longer read,
        // nor `job_title` (16.0.7: no screen shows it); every other column and embed of the list select is, word for word.
        expect(users.ROSTER_NEVER_READ).toEqual(['job_title', 'deleted_at', 'tokens_valid_from']);
        const listLessGrants = users.USER_LIST_SELECT_QUERY.replace(`, ${ROLE_GRANTS_LIST}`, '').replace(', job_title,', ',').replace(', deleted_at,', ',').replace(', tokens_valid_from,', ',');
        expect(squash(users.ROSTER_SELECT)).toBe(squash(listLessGrants));
        expect(users.ROSTER_SELECT).not.toContain('role_permissions');
        expect(users.ROSTER_SELECT).toContain('role:roles!inner(id, name, description)');
        expect(users.USER_LIST_SELECT_QUERY).toContain(`role:roles!inner(id, name, description, ${ROLE_GRANTS_LIST})`);
    });

    it('its retry without the callsign embed is the same select less the profile, and so is the list select\'s', () => {
        expect(squash(users.ROSTER_SELECT_BASE)).toBe(squash(users.ROSTER_SELECT.replace(/,\s*profile:member_profiles[^)]*\(callsign\)\s*$/, '')));
    });

    it('Every users column the list select reads is placed, on the roster (under its gate, or for every viewer) or never read', () => {
        const top = (sel: string) => {
            const out: string[] = [];
            let depth = 0;
            let cur = '';
            for (const ch of sel) {
                if (ch === '(') depth++;
                if (ch === ')') depth--;
                if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
                cur += ch;
            }
            out.push(cur.trim());
            return out.filter((t) => t && !t.includes('('));
        };
        const listCols = top(users.USER_LIST_SELECT_QUERY);
        const placed = [...users.ROSTER_COLUMNS.map(([c]) => c), ...users.ROSTER_NEVER_READ];
        // A new users column joins the roster only once it is placed here (and its gate decided): it never rides by default.
        expect([...placed].sort()).toEqual([...listCols].sort());
        expect(new Set(placed).size).toBe(placed.length);
        // The widest select reads every placed column but the never-read ones.
        expect(top(users.ROSTER_SELECT)).toEqual(users.ROSTER_COLUMNS.map(([c]) => c));
    });

    it('the grants read names each role\'s id and grants under their own alias, never a role list column', () => {
        expect(users.ROSTER_ROLE_GRANTS_SELECT).toBe(`id, grants:${ROLE_GRANTS_LIST}`);
        expect(ROSTER_GRANTS_ALIAS).not.toBe('roles');
    });
});
